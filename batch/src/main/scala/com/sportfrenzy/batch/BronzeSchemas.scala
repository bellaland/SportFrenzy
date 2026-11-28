package com.sportfrenzy.batch

import java.io.{BufferedReader, InputStreamReader}
import java.nio.charset.StandardCharsets
import org.apache.hadoop.fs.Path
import org.apache.spark.sql.SparkSession
import org.apache.spark.sql.types.{StringType, StructField, StructType}

object BronzeSchemas {
  final case class SourceSpec(source: String, filename: String, columns: Vector[String]) {
    def path(base: String): String =
      s"${base.stripSuffix("/")}/bronze/$source/through_2025/$filename"

    def schema: StructType =
      StructType(columns.map(name => StructField(name, StringType, nullable = true)))
  }

  val all: Vector[SourceSpec] = Vector(
    SourceSpec("retrosheet", "gameinfo.csv",
      "gid,visteam,hometeam,site,date,number,starttime,daynight,innings,tiebreaker,usedh,htbf,timeofgame,attendance,fieldcond,precip,sky,temp,winddir,windspeed,oscorer,forfeit,suspend,umphome,ump1b,ump2b,ump3b,umplf,umprf,wp,lp,save,gametype,vruns,hruns,wteam,lteam,line,batteries,lineups,box,pbp,season".split(",").toVector),
    SourceSpec("retrosheet", "teamstats.csv",
      "gid,team,inn1,inn2,inn3,inn4,inn5,inn6,inn7,inn8,inn9,inn10,inn11,inn12,inn13,inn14,inn15,inn16,inn17,inn18,inn19,inn20,inn21,inn22,inn23,inn24,inn25,inn26,inn27,inn28,lob,mgr,stattype,b_pa,b_ab,b_r,b_h,b_d,b_t,b_hr,b_rbi,b_sh,b_sf,b_hbp,b_w,b_iw,b_k,b_sb,b_cs,b_gdp,b_xi,b_roe,p_ipouts,p_noout,p_bfp,p_h,p_d,p_t,p_hr,p_r,p_er,p_w,p_iw,p_k,p_hbp,p_wp,p_bk,p_sh,p_sf,p_sb,p_cs,p_pb,d_po,d_a,d_e,d_dp,d_tp,d_pb,d_wp,d_sb,d_cs,start_l1,start_l2,start_l3,start_l4,start_l5,start_l6,start_l7,start_l8,start_l9,start_f1,start_f2,start_f3,start_f4,start_f5,start_f6,start_f7,start_f8,start_f9,start_f10,date,number,site,vishome,opp,win,loss,tie,gametype,box,pbp".split(",").toVector),
    SourceSpec("retrosheet", "batting.csv",
      "gid,id,team,b_lp,b_seq,stattype,b_pa,b_ab,b_r,b_h,b_d,b_t,b_hr,b_rbi,b_sh,b_sf,b_hbp,b_w,b_iw,b_k,b_sb,b_cs,b_gdp,b_xi,b_roe,dh,ph,pr,date,number,site,vishome,opp,win,loss,tie,gametype,box,pbp".split(",").toVector),
    SourceSpec("retrosheet", "pitching.csv",
      "gid,id,team,p_seq,stattype,p_ipouts,p_noout,p_bfp,p_h,p_d,p_t,p_hr,p_r,p_er,p_w,p_iw,p_k,p_hbp,p_wp,p_bk,p_sh,p_sf,p_sb,p_cs,p_pb,wp,lp,save,p_gs,p_gf,p_cg,date,number,site,vishome,opp,win,loss,tie,gametype,box,pbp".split(",").toVector),
    SourceSpec("retrosheet", "fielding.csv",
      "gid,id,team,d_seq,d_pos,stattype,d_ifouts,d_po,d_a,d_e,d_dp,d_tp,d_pb,d_wp,d_sb,d_cs,d_gs,date,number,site,vishome,opp,win,loss,tie,gametype,box,pbp".split(",").toVector),
    SourceSpec("retrosheet", "plays.csv",
      "gid,event,inning,top_bot,vis_home,site,batteam,pitteam,score_v,score_h,batter,pitcher,lp,bat_f,bathand,pithand,balls,strikes,count,pitches,nump,pa,ab,single,double,triple,hr,sh,sf,hbp,walk,k,xi,roe,fc,othout,noout,oth,bip,bunt,ground,fly,line,iw,gdp,othdp,tp,fle,wp,pb,bk,oa,di,sb2,sb3,sbh,cs2,cs3,csh,pko1,pko2,pko3,k_safe,e1,e2,e3,e4,e5,e6,e7,e8,e9,outs_pre,outs_post,br1_pre,br2_pre,br3_pre,br1_post,br2_post,br3_post,lob_id1,lob_id2,lob_id3,pr1_pre,pr2_pre,pr3_pre,pr1_post,pr2_post,pr3_post,run_b,run1,run2,run3,prun_b,prun1,prun2,prun3,ur_b,ur1,ur2,ur3,rbi_b,rbi1,rbi2,rbi3,runs,rbi,er,tur,l1,l2,l3,l4,l5,l6,l7,l8,l9,lf1,lf2,lf3,lf4,lf5,lf6,lf7,lf8,lf9,f2,f3,f4,f5,f6,f7,f8,f9,po0,po1,po2,po3,po4,po5,po6,po7,po8,po9,a1,a2,a3,a4,a5,a6,a7,a8,a9,fseq,batout1,batout2,batout3,brout_b,brout1,brout2,brout3,firstf,loc,hittype,dpopp,pivot,pn,umphome,ump1b,ump2b,ump3b,umplf,umprf,date,gametype,pbp".split(",").toVector),
    SourceSpec("retrosheet", "allplayers.csv",
      "id,last,first,bat,throw,team,g,g_p,g_sp,g_rp,g_c,g_1b,g_2b,g_3b,g_ss,g_lf,g_cf,g_rf,g_of,g_dh,g_ph,g_pr,first_g,last_g,season".split(",").toVector),
    SourceSpec("lahman", "Teams.csv",
      "yearID,lgID,teamID,franchID,divID,Rank,G,Ghome,W,L,DivWin,WCWin,LgWin,WSWin,R,AB,H,2B,3B,HR,BB,SO,SB,CS,HBP,SF,RA,ER,ERA,CG,SHO,SV,IPouts,HA,HRA,BBA,SOA,E,DP,FP,name,park,attendance,BPF,PPF,teamIDBR,teamIDlahman45,teamIDretro".split(",").toVector),
    SourceSpec("lahman", "Batting.csv",
      "playerID,yearID,stint,teamID,lgID,G,AB,R,H,2B,3B,HR,RBI,SB,CS,BB,SO,IBB,HBP,SH,SF,GIDP".split(",").toVector),
    SourceSpec("lahman", "Pitching.csv",
      "playerID,yearID,stint,teamID,lgID,W,L,G,GS,CG,SHO,SV,IPouts,H,ER,HR,BB,SO,BAOpp,ERA,IBB,WP,HBP,BK,BFP,GF,R,SH,SF,GIDP".split(",").toVector),
    SourceSpec("lahman", "People.csv",
      "ID,playerID,birthYear,birthMonth,birthDay,birthCity,birthCountry,birthState,deathYear,deathMonth,deathDay,deathCountry,deathState,deathCity,nameFirst,nameLast,nameGiven,weight,height,bats,throws,debut,bbrefID,finalGame,retroID".split(",").toVector),
    SourceSpec("lahman", "TeamsFranchises.csv",
      "franchID,franchName,active,NAassoc".split(",").toVector),
    SourceSpec("retrosheet", "ejections.csv",
      "GAMEID,DATE,DH,EJECTEE,EJECTEENAME,TEAM,JOB,UMPIRE,UMPIRENAME,INNING,REASON".split(",").toVector),
    SourceSpec("retrosheet", "discreps.csv",
      "ID,Player,Year,Team,Type,Pos,Cat,Game,Retro,Official,Cross,Code,X,Notes,Accepted".split(",").toVector)
  )

  def get(source: String, filename: String): SourceSpec =
    all.find(s => s.source == source && s.filename == filename).getOrElse(
      throw new IllegalArgumentException(s"No source manifest for $source/$filename"))

  def verifyHeaders(spark: SparkSession, base: String): Unit = {
    all.foreach { spec =>
      val path = new Path(spec.path(base))
      val fs = path.getFileSystem(spark.sparkContext.hadoopConfiguration)
      require(fs.exists(path), s"Missing Bronze file: $path")
      require(fs.getFileStatus(path).getLen > 0, s"Empty Bronze file: $path")

      val reader = new BufferedReader(new InputStreamReader(fs.open(path), StandardCharsets.UTF_8))
      val header = try reader.readLine() finally reader.close()
      require(header != null, s"Missing header: $path")
      val actual = header.stripPrefix("\uFEFF").split(",", -1).toVector
      require(actual == spec.columns,
        s"Header mismatch: $path; expected ${spec.columns.mkString(",")}; got ${actual.mkString(",")}")
      println(s"SCHEMA OK: ${spec.source}/${spec.filename} (${spec.columns.length} columns)")
    }
  }
}